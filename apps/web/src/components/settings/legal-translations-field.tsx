'use client';

import { PlusIcon, XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import {
  isLegalLinkAddress,
  isLocale,
  LEGAL_LINK_KINDS,
  type Locale,
  LOCALE_ENDONYMS,
  type Settings,
  SUPPORTED_LOCALES,
} from '@exocortex/contracts';
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@exocortex/ui';

const EMPTY = { imprint: '', privacy: '', terms: '' };

/**
 * The legal pages in other languages (issue #149): three addresses for every
 * language somebody added. A language whose addresses are all empty changes
 * nothing for a reader, so a half-filled one is a value like any other.
 */
export function LegalTranslationsField({
  id,
  value,
  onChange,
  described,
}: {
  id: string;
  value: unknown;
  onChange: (value: Settings['legal.translations']) => void;
  described: { 'aria-describedby': string; 'aria-invalid': boolean };
}) {
  const t = useTranslations('settings.legalTranslations');
  const tKeys = useTranslations('settings.keys.legal');
  const translations = isTranslations(value) ? value : {};
  const used = SUPPORTED_LOCALES.filter((locale) => translations[locale] !== undefined);
  const free = SUPPORTED_LOCALES.filter((locale) => translations[locale] === undefined);

  const inputs = used.flatMap((locale) =>
    LEGAL_LINK_KINDS.map((kind) => ({
      key: `${locale}-${kind}`,
      wrong: isWrong(translations[locale]?.[kind] ?? ''),
    })),
  );
  // A refused save focuses the element with the row's id: the address that is
  // wrong, otherwise the select, and the first address once no language is left.
  const target =
    (described['aria-invalid'] ? inputs.find((input) => input.wrong) : undefined) ??
    (free.length === 0 ? inputs[0] : undefined);
  const inputId = (key: string) => (target?.key === key ? id : `${id}-${key}`);

  const remove = (locale: Locale) => {
    const { [locale]: _gone, ...rest } = translations;
    onChange(rest);
  };

  return (
    <div className="flex flex-col gap-4">
      {used.length === 0 ? <p className="pt-2 text-sm">{t('none')}</p> : null}
      {used.map((locale) => (
        <fieldset key={locale} className="flex flex-col gap-2 rounded-md border border-border p-3">
          <legend className="px-1 text-sm font-medium" lang={locale}>
            {LOCALE_ENDONYMS[locale]}
          </legend>
          {LEGAL_LINK_KINDS.map((kind) => (
            <div key={kind} className="flex flex-col gap-1">
              <Label htmlFor={inputId(`${locale}-${kind}`)}>{tKeys(`${kind}Url.label`)}</Label>
              <Input
                id={inputId(`${locale}-${kind}`)}
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={translations[locale]?.[kind] ?? ''}
                aria-describedby={described['aria-describedby']}
                aria-invalid={
                  described['aria-invalid'] && isWrong(translations[locale]?.[kind] ?? '')
                }
                onChange={(event) =>
                  onChange({
                    ...translations,
                    [locale]: { ...EMPTY, ...translations[locale], [kind]: event.target.value },
                  })
                }
              />
            </div>
          ))}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="self-start max-md:min-h-11"
            onClick={() => remove(locale)}
          >
            <XIcon aria-hidden />
            {t('remove', { language: LOCALE_ENDONYMS[locale] })}
          </Button>
        </fieldset>
      ))}
      {free.length === 0 ? null : (
        <Select
          // Back to its invitation after every choice: it adds, it holds nothing.
          value={null}
          onValueChange={(next) => {
            if (isLocale(next)) onChange({ ...translations, [next]: EMPTY });
          }}
        >
          <SelectTrigger
            id={target === undefined ? id : `${id}-add`}
            className="w-full"
            aria-describedby={described['aria-describedby']}
          >
            <PlusIcon aria-hidden className="size-4 text-muted-foreground" />
            <SelectValue>{() => t('add')}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {free.map((locale) => (
              <SelectItem key={locale} value={locale} lang={locale}>
                {LOCALE_ENDONYMS[locale]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}

/** What the API refuses; an empty address is "no page in this language". */
function isWrong(address: string): boolean {
  const trimmed = address.trim();
  return trimmed !== '' && !isLegalLinkAddress(trimmed);
}

/** While somebody types, an address may be unfinished, so only the shape is asked. */
function isTranslations(value: unknown): value is Settings['legal.translations'] {
  return (
    typeof value === 'object' && value !== null && Object.keys(value).every((key) => isLocale(key))
  );
}
