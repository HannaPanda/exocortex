import { z } from 'zod';

/**
 * What a person may be told about, and over which transport (issue #105).
 *
 * Before this file there were two unrelated vocabularies. Push knew three
 * `PushNotificationKind`s stored on a device (ADR-048); mail knew six
 * `MailTemplateName`s and no switch at all, so a share notification went out
 * whether or not anybody wanted it. Neither is the thing a person means when
 * they say "tell me about comments but not by mail": that sentence names an
 * *occasion* and a *channel*, and the two are separate questions.
 *
 * So the occasion is `NotificationKind` and the transport is
 * `NotificationChannel`, and `NOTIFICATION_CATALOG` is the one table that says
 * which pairs exist, which delivery modes each pair allows, what happens when
 * nobody has decided, and -- the part that keeps ADR-048 intact -- whether the
 * preference for that pair lives on a device or on the account.
 *
 * The catalogue is deliberately not a cross product. A pair that appears here
 * is a pair something actually delivers: a switch that reaches no sender is a
 * promise the deployment does not keep.
 */

export const notificationKinds = [
  'SHARE',
  'COMMENT',
  'CALENDAR',
  'AGENT',
  'FAILURE',
  'AI_RUN',
  'EXTRACTION',
  'SUBSCRIPTION_FALLBACK',
  'MODEL_NOT_COVERED',
  'MODEL_UNAVAILABLE',
  'MEMORY_JOB',
  'MEMBER_MESSAGE',
  'INVITATION',
  'ATTENTION',
] as const;
export const notificationKindSchema = z.enum(notificationKinds);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

/**
 * `TELEGRAM` is a linked private chat (issue #211, ADR-134, ADR-135). Its
 * answers live on the account like mail's: a person has one link, not one per
 * browser, and nothing reaches the chat until they made that link themselves.
 */
export const notificationChannels = ['PUSH', 'EMAIL', 'TELEGRAM'] as const;
export const notificationChannelSchema = z.enum(notificationChannels);
export type NotificationChannel = z.infer<typeof notificationChannelSchema>;

/**
 * How much of a channel a person wants for one occasion.
 *
 * `DAILY_DIGEST` was in this union before anything produced one: the routing
 * layer had to be able to answer "queue now, or collect for later" before
 * anything collected, and a mode added afterwards would have meant migrating
 * rows that already said `IMMEDIATE`. Issue #106 added the other half -- the
 * `COMMENT`/`EMAIL` entry below offers it, and `send-comment-digests` sends
 * it (ADR-053).
 */
export const notificationDeliveryModes = ['OFF', 'IMMEDIATE', 'DAILY_DIGEST'] as const;
export const notificationDeliveryModeSchema = z.enum(notificationDeliveryModes);
export type NotificationDeliveryMode = z.infer<typeof notificationDeliveryModeSchema>;

/**
 * Where the answer for one pair is kept.
 *
 * `device` is ADR-048's model and stays exactly as it was: the phone in a
 * pocket and the desktop at work hold their own `kinds` column, because a
 * per-person push switch cannot express what people actually want. `account`
 * is a row in `notification_preference`, because an address belongs to a
 * person and not to a browser.
 */
export const notificationPreferenceScopes = ['device', 'account'] as const;
export const notificationPreferenceScopeSchema = z.enum(notificationPreferenceScopes);
export type NotificationPreferenceScope = z.infer<typeof notificationPreferenceScopeSchema>;

export interface NotificationChannelSupport {
  /** Every mode a person may pick for this pair. Never empty. */
  readonly modes: readonly NotificationDeliveryMode[];
  /** What holds while nobody has decided. Always one of `modes`. */
  readonly defaultMode: NotificationDeliveryMode;
  readonly storedOn: NotificationPreferenceScope;
}

/**
 * What an occasion is called is not here. It is `account.notifications.kinds`
 * in the message catalogue, keyed by the kind, so the settings page and the
 * `label` an agent reads in `GET /api/me/notification-preferences` are the
 * same words in the reader's language (issue #98, ADR-062).
 */
export interface NotificationKindEntry {
  readonly channels: Readonly<Partial<Record<NotificationChannel, NotificationChannelSupport>>>;
}

/** Off, or delivered the moment it happens. What a switch expresses. */
const SWITCH: readonly NotificationDeliveryMode[] = ['OFF', 'IMMEDIATE'];

/**
 * The same, plus collecting for later. What a channel expresses that can also
 * carry several occurrences in one message (issue #106).
 *
 * Only mail offers it. A digest is a page of text somebody reads when they get
 * round to it, and a push notification is a line on a lock screen at the
 * moment something happens -- a collected push would arrive as a nudge about
 * something that stopped being news yesterday.
 */
const SWITCH_WITH_DIGEST: readonly NotificationDeliveryMode[] = [
  'OFF',
  'IMMEDIATE',
  'DAILY_DIGEST',
];

export const NOTIFICATION_CATALOG: Readonly<Record<NotificationKind, NotificationKindEntry>> = {
  SHARE: {
    channels: {
      // Mail and nothing else: a share is the one notification whose whole
      // point is to reach somebody who is not looking at this deployment, and
      // who may not have a device registered here at all (issue #103).
      EMAIL: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'account' },
    },
  },
  COMMENT: {
    channels: {
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
      /**
       * Mail as well, and the only pair that can collect (issue #106,
       * ADR-053). A comment is the one occasion here that arrives in bursts:
       * a thread is four replies in ten minutes, and four letters about them
       * is how somebody learns to filter this sender into a folder.
       *
       * `OFF` by default, unlike the share mail beside it. Push already
       * reaches whoever registered a device, so nothing is lost by silence
       * here -- and a deployment that gains a feature must not thereby start
       * writing to people who never asked it to.
       */
      EMAIL: { modes: SWITCH_WITH_DIGEST, defaultMode: 'OFF', storedOn: 'account' },
    },
  },
  CALENDAR: {
    channels: {
      // No mail, on purpose: a reminder that arrives whenever a mail client
      // next polls is a reminder for the wrong minute.
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
      /**
       * The same reminder in the linked chat (issue #211, ADR-135): the
       * appointment's title, time and place, and a link. Off until asked
       * for, because push already reaches whoever registered a device, and
       * a reminder names what somebody is doing next to a messenger's
       * servers.
       */
      TELEGRAM: { modes: SWITCH, defaultMode: 'OFF', storedOn: 'account' },
    },
  },
  AGENT: {
    channels: {
      /**
       * A message to oneself, on purpose (`POST /api/me/notify`, issue #30,
       * ADR-048): an agent saying its long run is done, a script on a server
       * saying the backup failed.
       */
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
      /**
       * The same message in the linked chat (issue #211, ADR-135 addendum),
       * escaped as plain text. On by default, unlike the other Telegram pairs
       * that repeat a push: nothing sends it but a credential the person
       * issued themselves, or an agent acting for them, and a script that
       * reports into a chat was set up by somebody who wanted it there.
       */
      TELEGRAM: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'account' },
    },
  },
  FAILURE: {
    channels: {
      /**
       * Mail, and on by default (issue #107). The other mail rows that start
       * out on are the ones whose silence costs something, and this is the
       * clearest of them: a rule that switched itself off does nothing until
       * somebody switches it back on, and the person who wrote it is the only
       * one who will. Nothing else in the deployment would ever tell them.
       *
       * No push. What this reports is still true tomorrow, and the person it
       * concerns is by definition not watching the rule when it fails.
       */
      EMAIL: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'account' },
    },
  },
  AI_RUN: {
    channels: {
      /**
       * An AI chat answer is ready after a wait long enough to have looked
       * away (issue #320). Push only: an answer is news for the minute it
       * arrives, and a mail about it would be read after the person already
       * went back to the chat. Existing devices do not gain it (the migration
       * leaves their `kinds` alone); a device registered later starts with
       * everything, like for every other kind.
       */
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
      /**
       * The chat's title and a link, never the answer (ADR-135). Off by
       * default: it is the same nudge push already gives. A run that was
       * asked over Telegram is never announced here, because its answer
       * goes to the chat anyway (ADR-134).
       */
      TELEGRAM: { modes: SWITCH, defaultMode: 'OFF', storedOn: 'account' },
    },
  },
  EXTRACTION: {
    channels: {
      /**
       * The PDF text engine stopped answering, came back, or a PDF was given
       * up after waiting 24 hours for it (issue #384, ADR-110). Push only and
       * to the deployment's admins only, because they are the ones who can
       * restart it; it names how many files wait, never a file.
       */
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
      TELEGRAM: { modes: SWITCH, defaultMode: 'OFF', storedOn: 'account' },
    },
  },
  /*
   * The operational notices (issue #385, ADR-111): what only the application
   * knows went wrong in the background. Push only and to the deployment's
   * admins only, like `EXTRACTION`, each switchable per device so an admin
   * can keep one occasion and drop another. They name kinds, counts, amounts
   * and model slugs, never a page, a prompt or an answer.
   */
  SUBSCRIPTION_FALLBACK: {
    channels: {
      /** Daily: answers a subscription refused and OpenRouter served instead. */
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
      TELEGRAM: { modes: SWITCH, defaultMode: 'OFF', storedOn: 'account' },
    },
  },
  MODEL_NOT_COVERED: {
    channels: {
      /** At once, once per model and day: the subscription's plan lacks a model. */
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
      TELEGRAM: { modes: SWITCH, defaultMode: 'OFF', storedOn: 'account' },
    },
  },
  MODEL_UNAVAILABLE: {
    channels: {
      /** At once, once until it answers again: nobody serves a model any more. */
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
      TELEGRAM: { modes: SWITCH, defaultMode: 'OFF', storedOn: 'account' },
    },
  },
  MEMORY_JOB: {
    channels: {
      /** Daily: memory capture or consolidation jobs that failed. */
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
      TELEGRAM: { modes: SWITCH, defaultMode: 'OFF', storedOn: 'account' },
    },
  },
  MEMBER_MESSAGE: {
    channels: {
      /**
       * A short message another person (or an agent acting for them) sent on
       * purpose (issue #394, ADR-117). Push only: it is a tap on the shoulder,
       * and a mail would make this deployment a mail relay for its members.
       * On by default, and every existing device gained it, because a message
       * from somebody one works with is exactly what a person registers a
       * device for; one switch per device turns it off again.
       */
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
    },
  },
  INVITATION: {
    channels: {
      /**
       * Somebody invited this account into a workspace (issue #442). Push
       * only: the mail with the link is the invitation itself and always
       * goes, because an inviter told that no mail was sent would learn that
       * the address has an account.
       */
      PUSH: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'device' },
    },
  },
  ATTENTION: {
    channels: {
      /**
       * A question or an approval waits for this person (ADR-067, ADR-068,
       * issue #211, ADR-135): its title and a link to where it is answered.
       * Telegram only, and on by default, the one Telegram pair that is: a
       * blocked piece of work waits for exactly this person, and somebody
       * who linked a chat to the assistant linked it to hear when the
       * assistant needs them. Answering stays in the browser.
       */
      TELEGRAM: { modes: SWITCH, defaultMode: 'IMMEDIATE', storedOn: 'account' },
    },
  },
};

/**
 * Occasions only the deployment's admins are ever sent (issues #384, #385).
 * Offering the switch to anybody else would be a promise nothing keeps, so
 * the account-wide list leaves them out for everybody else.
 */
export const ADMIN_ONLY_NOTIFICATION_KINDS: ReadonlySet<NotificationKind> = new Set([
  'EXTRACTION',
  'SUBSCRIPTION_FALLBACK',
  'MODEL_NOT_COVERED',
  'MODEL_UNAVAILABLE',
  'MEMORY_JOB',
]);

/** The pairs whose answer is a row on the account, in catalogue order. */
export const ACCOUNT_NOTIFICATION_PAIRS: readonly {
  readonly kind: NotificationKind;
  readonly channel: NotificationChannel;
  readonly support: NotificationChannelSupport;
}[] = notificationKinds.flatMap((kind) =>
  notificationChannels.flatMap((channel) => {
    const support = NOTIFICATION_CATALOG[kind].channels[channel];
    return support !== undefined && support.storedOn === 'account'
      ? [{ kind, channel, support }]
      : [];
  }),
);

/**
 * The support entry for a pair, or undefined when the pair does not exist.
 *
 * Every caller that decides whether to deliver goes through this rather than
 * reading the record directly, so "this combination was never built" and "this
 * person switched it off" stay two different answers.
 */
export function notificationSupport(
  kind: NotificationKind,
  channel: NotificationChannel,
): NotificationChannelSupport | undefined {
  return NOTIFICATION_CATALOG[kind].channels[channel];
}

export const notificationPreferenceSchema = z.object({
  kind: notificationKindSchema,
  channel: notificationChannelSchema,
  /** The occasion's name and meaning, in the requester's language (ADR-062). */
  label: z.string(),
  description: z.string(),
  /** Every mode this pair allows, so a client never offers one that is refused. */
  modes: z.array(notificationDeliveryModeSchema).min(1),
  defaultMode: notificationDeliveryModeSchema,
  /** What holds right now: the stored row, or `defaultMode` when there is none. */
  mode: notificationDeliveryModeSchema,
});
export type NotificationPreference = z.infer<typeof notificationPreferenceSchema>;

/**
 * The account-wide answers only.
 *
 * The device-scoped half is not repeated here: it is one row per browser and
 * `GET /api/me/push/devices` already answers it. A response that carried both
 * would have to invent a single value for something that legitimately differs
 * between a phone and a desktop.
 */
export const notificationPreferencesResponseSchema = z.object({
  preferences: z.array(notificationPreferenceSchema),
});
export type NotificationPreferencesResponse = z.infer<typeof notificationPreferencesResponseSchema>;

export const updateNotificationPreferenceRequestSchema = z.object({
  kind: notificationKindSchema,
  channel: notificationChannelSchema,
  mode: notificationDeliveryModeSchema,
});
export type UpdateNotificationPreferenceRequest = z.infer<
  typeof updateNotificationPreferenceRequestSchema
>;
