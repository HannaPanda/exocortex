'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { type ReceivedInvitation } from '@exocortex/contracts';
import { Alert, AlertDescription, Button, ErrorState } from '@exocortex/ui';

import { useAnswerInvitation, useReceivedInvitations } from '@/lib/api/invitation-queries';
import { useFormatter } from '@/lib/formatter';

/**
 * Invitations into workspaces, on "Wartet auf dich" (issue #442).
 *
 * Above the list and only while there is one: an invitation belongs to no
 * workspace the reader is in, so it is not an attention item, but it waits on
 * them in exactly the same sense. Accepting opens the workspace, because that
 * is what somebody accepts it for.
 */
export function ReceivedInvitations() {
  const t = useTranslations('invitations.received');
  const invitations = useReceivedInvitations();
  if (invitations.isError) {
    return <ErrorState title={t('loadFailed')} onRetry={() => void invitations.refetch()} />;
  }
  if (invitations.data === undefined || invitations.data.length === 0) return null;
  return (
    <section className="mt-6" data-testid="received-invitations">
      <h2 className="text-sm font-medium">{t('title')}</h2>
      <ul className="mt-2 flex flex-col gap-3">
        {invitations.data.map((invitation) => (
          <li key={invitation.id}>
            <InvitationCard invitation={invitation} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function InvitationCard({ invitation }: { invitation: ReceivedInvitation }) {
  const t = useTranslations('invitations.received');
  const roleLabel = useTranslations('invitations.table.roles');
  const format = useFormatter();
  const router = useRouter();
  const answer = useAnswerInvitation();
  const respond = (accept: boolean): void => {
    answer.mutate(
      { id: invitation.id, accept },
      {
        onSuccess: (workspaceId) => {
          if (workspaceId !== null) router.push(`/arbeitsbereich/${workspaceId}`);
        },
      },
    );
  };
  return (
    <article className="rounded-lg border border-border p-4">
      <p className="text-sm">
        {t('text', { inviter: invitation.invitedByName, workspace: invitation.workspaceName })}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {t('detail', {
          email: invitation.invitedByEmail,
          role: roleLabel(invitation.workspaceRole),
          date: format.dateTime(new Date(invitation.expiresAt), { dateStyle: 'medium' }),
        })}
      </p>
      {answer.isError ? (
        <Alert variant="destructive" className="mt-3">
          <AlertDescription>{t('failed', { reason: answer.error.message })}</AlertDescription>
        </Alert>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={answer.isPending}
          onClick={() => respond(true)}
          data-testid={`accept-invitation-${invitation.id}`}
        >
          {t('accept')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={answer.isPending}
          onClick={() => respond(false)}
          data-testid={`decline-invitation-${invitation.id}`}
        >
          {t('decline')}
        </Button>
      </div>
    </article>
  );
}
