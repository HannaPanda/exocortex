'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { type InvitationPreview, type ReceivedInvitation } from '@exocortex/contracts';
import { Alert, AlertDescription, Button, Card, CardContent, ErrorState } from '@exocortex/ui';

import { useAnswerInvitation, useReceivedInvitations } from '@/lib/api/invitation-queries';
import { useFormatter } from '@/lib/formatter';

/**
 * Invitations into workspaces, on "Wartet auf dich" (issue #442).
 *
 * Above the list and only while there is one: an invitation belongs to no
 * workspace the reader is in, so it is not an attention item, but it waits on
 * them in exactly the same sense. It is answered on the page the link in the
 * mail opens (`AnswerInvitation`), so here it says where to look.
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
      <p className="mt-3 text-sm">{t('openMail')}</p>
    </article>
  );
}

/**
 * The answer itself, on the page the link in the mail opens, for somebody
 * signed in to the invited account. The link is the proof that the mailbox is
 * theirs, so nothing else in the application can answer (ADR-142).
 */
export function AnswerInvitation({
  token,
  invitation,
}: {
  token: string;
  invitation: InvitationPreview;
}) {
  const t = useTranslations('invitations.received');
  const router = useRouter();
  const answer = useAnswerInvitation();
  const respond = (accept: boolean): void => {
    answer.mutate(
      { token, accept },
      {
        onSuccess: (workspaceId) =>
          router.replace(
            workspaceId === null ? '/arbeitsbereich' : `/arbeitsbereich/${workspaceId}`,
          ),
      },
    );
  };
  const pending = answer.isPending || answer.isSuccess;
  return (
    <Card>
      <CardContent className="flex flex-col gap-4 pt-6" data-testid="answer-invitation">
        <h1 className="exocortex-page-title">{t('title')}</h1>
        <p className="text-sm">
          {t('text', {
            inviter: invitation.invitedByName,
            workspace: invitation.workspaceName ?? '',
          })}
        </p>
        {answer.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{t('failed', { reason: answer.error.message })}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button disabled={pending} onClick={() => respond(true)} data-testid="accept-invitation">
            {t('accept')}
          </Button>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => respond(false)}
            data-testid="decline-invitation"
          >
            {t('decline')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
