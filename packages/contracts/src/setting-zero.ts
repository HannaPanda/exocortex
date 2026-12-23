import { type SettingKey } from './settings';

/**
 * What a stored 0 means for the numeric settings where 0 is no amount at all
 * (issue #202): a retention that never clears, a half-life with no decay.
 *
 * Listed by key rather than read off a `*Days` suffix, because other day
 * counts know no such zero. The form shows these as a switch beside the
 * number, so nobody reads 0 as "delete at once"; storage and API keep the 0.
 */
export type SettingZeroMeaning = 'unlimited' | 'noDecay';

export const SETTING_ZERO_MEANS: Readonly<Partial<Record<SettingKey, SettingZeroMeaning>>> = {
  'ai.runPayloadRetentionDays': 'unlimited',
  'memory.retentionDays': 'unlimited',
  'agents.journalRetentionDays': 'unlimited',
  'automations.runRetentionDays': 'unlimited',
  'render.jobRetentionDays': 'unlimited',
  'projects.buildRetentionDays': 'unlimited',
  'memory.factHalfLifeDays': 'noDecay',
  'attachments.workspaceStorageLimitBytes': 'unlimited',
  'retention.expiredSessionDays': 'unlimited',
  'retention.revokedAccessDays': 'unlimited',
  'retention.auditLogDays': 'unlimited',
  'retention.deletionReceiptDays': 'unlimited',
  'retention.outboxDays': 'unlimited',
  'retention.aiRunEventDays': 'unlimited',
  'retention.inactiveChatDays': 'unlimited',
  'retention.weeklySnapshotDays': 'unlimited',
  'retention.trashDays': 'unlimited',
  'retention.deletedFileDays': 'unlimited',
};

/**
 * What switching "unlimited" off gives a setting whose default is the 0
 * itself, when 30 of its unit would be nonsense: 30 bytes of storage are no
 * limit anybody means.
 */
export const ZERO_MEANS_LIMITED: Readonly<Partial<Record<SettingKey, number>>> = {
  'attachments.workspaceStorageLimitBytes': 10 * 1_024 * 1_024 * 1_024,
};
