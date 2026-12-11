'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type StorageUsageFigures,
  type StorageUsageResponse,
  type StorageUsageWorkspace,
} from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  ErrorState,
  LoadingState,
  Readout,
  SectionRule,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@exocortex/ui';

import { SettingRow } from '@/components/settings/setting-row';
import { useAdminStorageUsage, useSetStorageLimit } from '@/lib/api/admin-queries';
import { ApiError } from '@/lib/api/client';
import { formatBytes } from '@/lib/bytes';
import { useFormatter } from '@/lib/formatter';

type Formatter = ReturnType<typeof useFormatter>;

/** "12 · 3,4 MB": how many, and how large. */
function figures(value: StorageUsageFigures, format: Formatter): string {
  return `${format.number(value.count)} · ${formatBytes(value.bytes, format)}`;
}

const LIMIT_KEY = 'attachments.workspaceStorageLimitBytes';

/** Whose limit the dialog edits: the deployment's, or one workspace's own. */
type LimitTarget = { kind: 'deployment' } | { kind: 'workspace'; workspace: StorageUsageWorkspace };

/**
 * Sets a storage limit (issue #272, step 1c). The control is the settings
 * form's own row for the setting, so the amount, the unit and the switch for
 * "no limit" read the same here as under Einstellungen. For a workspace the
 * switch means "no limit of its own": it inherits the deployment's again.
 */
function LimitDialog({
  target,
  deploymentLimitBytes,
  onClose,
}: {
  target: LimitTarget;
  deploymentLimitBytes: number | null;
  onClose: () => void;
}) {
  const t = useTranslations('admin.storage.limitDialog');
  const format = useFormatter();
  const mutation = useSetStorageLimit();
  const current =
    target.kind === 'deployment'
      ? deploymentLimitBytes
      : target.workspace.ownLimit
        ? target.workspace.limitBytes
        : null;
  const [draft, setDraft] = React.useState<number>(current ?? 0);
  const inherited =
    deploymentLimitBytes === null ? t('none') : formatBytes(deploymentLimitBytes, format);

  function save(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    mutation.mutate(
      {
        ...(target.kind === 'workspace' ? { workspaceId: target.workspace.workspaceId } : {}),
        limitBytes: draft === 0 ? null : draft,
      },
      { onSuccess: onClose },
    );
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>
          {target.kind === 'deployment'
            ? t('deploymentTitle')
            : t('workspaceTitle', { name: target.workspace.name })}
        </DialogTitle>
        <DialogDescription>
          {target.kind === 'deployment'
            ? t('deploymentDescription')
            : t('workspaceDescription', { inherited })}
        </DialogDescription>
      </DialogHeader>
      <SettingRow
        settingKey={LIMIT_KEY}
        value={draft}
        onChange={(next) => {
          if (typeof next === 'number') setDraft(next);
        }}
        models={[]}
      />
      {mutation.isError ? (
        <Alert variant="destructive">
          <AlertDescription>
            {mutation.error instanceof ApiError ? mutation.error.message : t('failed')}
          </AlertDescription>
        </Alert>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={mutation.isPending} data-testid="storage-limit-save">
          {t('save')}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** "10 GB", or "Keine"; with whose it is for a workspace. */
function LimitCell({ workspace }: { workspace: StorageUsageWorkspace }) {
  const t = useTranslations('admin.storage');
  const format = useFormatter();
  if (workspace.limitBytes === null) {
    return <span className="text-muted-foreground">{t('noLimit')}</span>;
  }
  const share = workspace.totalBytes / workspace.limitBytes;
  return (
    <>
      <div className="tabular-nums">{formatBytes(workspace.limitBytes, format)}</div>
      <div className="text-xs text-muted-foreground">
        {t(workspace.ownLimit ? 'ownLimit' : 'inheritedLimit', {
          share: format.number(share, { style: 'percent', maximumFractionDigits: 0 }),
        })}
      </div>
    </>
  );
}

function WorkspaceTable({
  usage,
  onEdit,
}: {
  usage: StorageUsageResponse;
  onEdit: (workspace: StorageUsageWorkspace) => void;
}) {
  const t = useTranslations('admin.storage');
  const format = useFormatter();
  return (
    <Table narrow="list">
      <TableCaption>{t('caption')}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t('workspace')}</TableHead>
          <TableHead className="text-right">{t('files')}</TableHead>
          <TableHead className="text-right">{t('previews')}</TableHead>
          <TableHead className="text-right">{t('sum')}</TableHead>
          <TableHead className="text-right">{t('limit')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {usage.workspaces.map((workspace) => {
          const marks = [
            workspace.isMemory ? t('memory') : null,
            workspace.archived ? t('archived') : null,
          ].filter((mark): mark is string => mark !== null);
          const owners =
            workspace.owners.length === 0
              ? t('noOwner')
              : t('owners', { names: workspace.owners.map((owner) => owner.name).join(', ') });
          return (
            <TableRow key={workspace.workspaceId} data-testid="storage-workspace-row">
              <TableCell cell="title">
                <div className="font-medium">{workspace.name}</div>
                <div className="text-xs text-muted-foreground">
                  {[owners, ...marks].join(' · ')}
                </div>
              </TableCell>
              <TableCell label={t('files')} className="text-right tabular-nums">
                {figures(workspace.files, format)}
              </TableCell>
              <TableCell label={t('previews')} className="text-right tabular-nums">
                {figures(workspace.previews, format)}
              </TableCell>
              <TableCell label={t('sum')} className="text-right font-medium tabular-nums">
                {formatBytes(workspace.totalBytes, format)}
              </TableCell>
              <TableCell label={t('limit')} className="text-right">
                <LimitCell workspace={workspace} />
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto p-0"
                  onClick={() => onEdit(workspace)}
                  aria-label={t('editLimitFor', { name: workspace.name })}
                  data-testid="storage-limit-edit"
                >
                  {t('editLimit')}
                </Button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/**
 * The administration's storage page (issue #272, step 1b): how much of the
 * object storage each workspace occupies, largest first, with its owners.
 * The ground for sharing the cost (#262). Beside the use, each workspace's
 * storage limit and the deployment's, and where an admin sets them (step 1c).
 */
export function StorageReport() {
  const t = useTranslations('admin.storage');
  const format = useFormatter();
  const query = useAdminStorageUsage();
  const [target, setTarget] = React.useState<LimitTarget | null>(null);

  if (query.isPending) {
    return <LoadingState label={t('loading')} variant="skeleton" rows={4} />;
  }
  if (query.isError) {
    return <ErrorState title={t('loadFailed')} onRetry={() => void query.refetch()} />;
  }

  const usage = query.data;
  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-3">
        <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          <Readout
            label={t('total')}
            value={formatBytes(usage.total.totalBytes, format)}
            tone="live"
            note={t('totalNote', {
              files: usage.total.files.count,
              filesSize: formatBytes(usage.total.files.bytes, format),
              previews: usage.total.previews.count,
              previewsSize: formatBytes(usage.total.previews.bytes, format),
            })}
            data-testid="storage-total"
          />
          <Readout
            label={t('deploymentLimit')}
            value={
              usage.deploymentLimitBytes === null
                ? t('noLimit')
                : formatBytes(usage.deploymentLimitBytes, format)
            }
            note={t('deploymentLimitNote', { count: usage.workspaces.length })}
            data-testid="storage-deployment-limit"
          />
        </div>
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setTarget({ kind: 'deployment' })}
            data-testid="storage-deployment-limit-edit"
          >
            {t('editDeploymentLimit')}
          </Button>
        </div>
        <p className="max-w-measure text-sm text-muted-foreground">{t('explanation')}</p>
      </section>

      <section className="space-y-2">
        <SectionRule>{t('byWorkspace')}</SectionRule>
        {usage.workspaces.length === 0 ? (
          <EmptyState title={t('emptyTitle')} description={t('emptyDescription')} />
        ) : (
          <WorkspaceTable
            usage={usage}
            onEdit={(workspace) => setTarget({ kind: 'workspace', workspace })}
          />
        )}
      </section>

      <Dialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          {target === null ? null : (
            <LimitDialog
              target={target}
              deploymentLimitBytes={usage.deploymentLimitBytes}
              onClose={() => setTarget(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
