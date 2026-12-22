'use client';

import { useTranslations } from 'next-intl';

import { Alert, AlertDescription, Switch } from '@exocortex/ui';

import { type AskPersonTarget, useSetAskPerson } from '@/lib/api/admin-queries';
import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';

/**
 * "Asks me first" for one token or connected app (issue #445).
 *
 * `checked` is `null` where there is nothing to switch: a credential that
 * cannot do anything irreversible, or one that has ended.
 */
export function AskPersonSwitch({
  target,
  name,
  checked,
}: {
  target: AskPersonTarget;
  /** Whose switch it is, for a screen reader moving through the table. */
  name: string;
  checked: boolean | null;
}) {
  const t = useTranslations('account.askPerson');
  const setAskPerson = useSetAskPerson();
  if (checked === null) {
    return <span className="text-xs text-muted-foreground">{t('notNeeded')}</span>;
  }
  const code = setAskPerson.error instanceof ApiError ? setAskPerson.error.code : undefined;
  return (
    <>
      <Switch
        checked={checked}
        disabled={setAskPerson.isPending}
        aria-label={t('label', { name })}
        onCheckedChange={(askPerson) => setAskPerson.mutate({ ...target, askPerson })}
      />
      {setAskPerson.isError ? (
        <Alert variant="destructive" className="mt-2">
          <AlertDescription>{messageForCode(code)}</AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

/** What the switch does, said once above the table that has it. */
export function AskPersonHint() {
  const t = useTranslations('account.askPerson');
  return <p className="max-w-measure text-xs text-muted-foreground">{t('hint')}</p>;
}
