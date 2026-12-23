'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type WorkspaceCredential } from '@exocortex/contracts';
import { Alert, AlertDescription, Badge, Button, Input, Label, LoadingState } from '@exocortex/ui';

import { ApiError } from '@/lib/api/client';
import { messageForCode } from '@/lib/api/error-messages';
import {
  useRemoveWorkspaceCredential,
  useSetWorkspaceCredential,
  useWorkspaceCredentials,
} from '@/lib/api/workspace-settings-queries';
import { useFormatter } from '@/lib/formatter';

/**
 * This workspace's own provider key (issue #52, AP7, ADR-023).
 *
 * A form that can only ever write. The stored value never comes back, so there
 * is no field to prefill and no "show" button to offer: what the page can say
 * about a stored key is that it exists, what it ends in, and whether a run has
 * paid with it yet. Replacing means typing the new one; the old one is gone
 * either way.
 */
export function WorkspaceCredentialsForm({ workspaceId, isOwner }: WorkspaceCredentialsFormProps) {
  const query = useWorkspaceCredentials(workspaceId, isOwner);
  const store = useSetWorkspaceCredential(workspaceId);
  const remove = useRemoveWorkspaceCredential(workspaceId);
  const t = useTranslations('settings.credentials');

  const [secret, setSecret] = React.useState('');
  const [saved, setSaved] = React.useState(false);

  if (!isOwner) {
    return (
      <Alert data-testid="workspace-credentials-readonly">
        <AlertDescription>{t('readOnly')}</AlertDescription>
      </Alert>
    );
  }

  if (query.isPending || query.data === undefined) {
    return <LoadingState label={t('loading')} variant="skeleton" rows={2} />;
  }

  const openRouter: WorkspaceCredential | undefined = query.data.credentials.find(
    (entry) => entry.purpose === 'AI_OPENROUTER',
  );
  const errorCode =
    store.error instanceof ApiError
      ? store.error.code
      : remove.error instanceof ApiError
        ? remove.error.code
        : undefined;

  const deploymentPays = query.data.deploymentKeyAllowed;
  if (!query.data.available) {
    return (
      <Alert data-testid="workspace-credentials-unavailable">
        <AlertDescription>
          {t(deploymentPays ? 'unavailable' : 'unavailableOwnOnly')}
        </AlertDescription>
      </Alert>
    );
  }

  const save = (): void => {
    const value = secret.trim();
    if (value.length < 20) return;
    store.mutate(
      { purpose: 'AI_OPENROUTER', request: { secret: value } },
      {
        onSuccess: () => {
          setSecret('');
          setSaved(true);
        },
      },
    );
  };

  return (
    <div className="flex flex-col gap-4" data-testid="workspace-credentials">
      {errorCode !== undefined ? (
        <Alert variant="destructive" data-testid="workspace-credentials-error">
          <AlertDescription>{messageForCode(errorCode)}</AlertDescription>
        </Alert>
      ) : null}

      <PayingKey credential={openRouter} deploymentPays={deploymentPays} />

      <div className="flex max-w-md gap-2">
        <div className="flex-1">
          <Label htmlFor="workspace-openrouter-key" className="sr-only">
            {t('inputLabel')}
          </Label>
          <Input
            id="workspace-openrouter-key"
            data-testid="workspace-credential-input"
            type="password"
            autoComplete="off"
            placeholder={openRouter?.configured === true ? t('placeholderReplace') : 'sk-or-v1-…'}
            value={secret}
            onChange={(event) => {
              setSecret(event.target.value);
              setSaved(false);
            }}
          />
        </div>
        <Button
          onClick={save}
          disabled={secret.trim().length < 20 || store.isPending}
          data-testid="save-workspace-credential"
        >
          {openRouter?.configured === true ? t('replace') : t('save')}
        </Button>
      </div>

      {openRouter?.configured === true ? (
        <div>
          <Button
            variant="ghost"
            onClick={() => {
              setSaved(false);
              remove.mutate('AI_OPENROUTER');
            }}
            disabled={remove.isPending}
            data-testid="remove-workspace-credential"
          >
            {t('remove')}
          </Button>
        </div>
      ) : null}

      {saved ? (
        <p className="text-xs text-success" data-testid="workspace-credential-saved">
          {t('saved')}
        </p>
      ) : null}

      <p className="text-xs text-muted-foreground">
        {t(deploymentPays ? 'footnote' : 'footnoteOwnOnly')}
      </p>
    </div>
  );
}

/** Whose key pays here: the workspace's, the deployment's, or nobody's (issue #418). */
function PayingKey({ credential, deploymentPays }: PayingKeyProps) {
  const t = useTranslations('settings.credentials');
  const format = useFormatter();
  const own = credential?.configured === true ? credential : null;
  const lastUsed =
    own === null || own.lastUsedAt === null
      ? t('neverUsed')
      : t('lastUsed', {
          date: format.dateTime(new Date(own.lastUsedAt), {
            day: 'numeric',
            month: 'numeric',
            year: 'numeric',
          }),
        });

  return (
    <div className="flex items-center gap-2">
      <Badge
        variant={own === null ? 'outline' : 'secondary'}
        data-testid="workspace-credential-state"
      >
        {own === null ? t(deploymentPays ? 'deploymentKey' : 'noKey') : t('ownKey')}
      </Badge>
      <span className="text-xs text-muted-foreground">
        {own === null
          ? t(deploymentPays ? 'deploymentKeyHint' : 'noKeyHint')
          : `${t('endsWith', { hint: own.hint === '' ? t('hintUnknown') : own.hint })} · ${lastUsed}`}
      </span>
    </div>
  );
}

interface PayingKeyProps {
  credential: WorkspaceCredential | undefined;
  deploymentPays: boolean;
}

interface WorkspaceCredentialsFormProps {
  workspaceId: string;
  /** Reading and writing are the same bar here, so the caller passes one flag. */
  isOwner: boolean;
}
