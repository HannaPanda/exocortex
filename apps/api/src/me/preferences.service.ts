import { Inject, Injectable } from '@nestjs/common';

import {
  type AccentColour,
  type ActiveBlockMarkerSpan,
  applyOverviewLayoutPatch,
  type ChatScrollMode,
  type CodeLineNumbers,
  isLocale,
  isSpellcheckLanguage,
  isUsableTimeZone,
  type MotionLevel,
  normalizeOverviewLayout,
  type OutlinePinnedMode,
  type OutlineTransparency,
  type OverviewLayout,
  type TimeFormat,
  type UpdateUserPreferencesRequest,
  type UserPreferences,
} from '@exocortex/contracts';
import {
  type AccentColour as StoredAccentColour,
  type ActiveBlockMarkerSpan as StoredActiveBlockMarkerSpan,
  type ChatScrollMode as StoredChatScrollMode,
  type CodeLineNumbers as StoredCodeLineNumbers,
  type MotionLevel as StoredMotionLevel,
  type OutlinePinnedMode as StoredOutlinePinnedMode,
  type OutlineTransparency as StoredOutlineTransparency,
  Prisma,
  type PrismaClient,
  type TimeFormat as StoredTimeFormat,
} from '@exocortex/database';

import { AppError } from '../common/app-error';
import { confinedMembershipWhere } from '../common/correlation';
import { PRISMA } from '../platform/platform-tokens';

/** The wire spelling of the stored enum, and back (issue #282). */
const CHAT_SCROLL_FROM_ROW: Record<StoredChatScrollMode, ChatScrollMode> = {
  FOLLOW: 'follow',
  ANSWER_START: 'answerStart',
};
const CHAT_SCROLL_TO_ROW: Record<ChatScrollMode, StoredChatScrollMode> = {
  follow: 'FOLLOW',
  answerStart: 'ANSWER_START',
};

/** The same for the pinned outline (issue #283). */
const OUTLINE_PINNED_FROM_ROW: Record<StoredOutlinePinnedMode, OutlinePinnedMode> = {
  COLUMN: 'column',
  OVERLAY: 'overlay',
};
const OUTLINE_PINNED_TO_ROW: Record<OutlinePinnedMode, StoredOutlinePinnedMode> = {
  column: 'COLUMN',
  overlay: 'OVERLAY',
};
const OUTLINE_TRANSPARENCY_FROM_ROW: Record<StoredOutlineTransparency, OutlineTransparency> = {
  NONE: 'none',
  LIGHT: 'light',
  STRONG: 'strong',
};
const OUTLINE_TRANSPARENCY_TO_ROW: Record<OutlineTransparency, StoredOutlineTransparency> = {
  none: 'NONE',
  light: 'LIGHT',
  strong: 'STRONG',
};

/** The line numbers of code blocks (issue #321). */
/** How much the interface moves (issue #299). */
const MOTION_FROM_ROW: Record<StoredMotionLevel, MotionLevel> = {
  OFF: 'off',
  SUBTLE: 'subtle',
  MORE: 'more',
};
const MOTION_TO_ROW: Record<MotionLevel, StoredMotionLevel> = {
  off: 'OFF',
  subtle: 'SUBTLE',
  more: 'MORE',
};

/** The signal colour the interface draws in (issue #371). */
const ACCENT_FROM_ROW: Record<StoredAccentColour, AccentColour> = {
  AMBER: 'amber',
  RED: 'red',
  VIOLET: 'violet',
  BLUE: 'blue',
};
const ACCENT_TO_ROW: Record<AccentColour, StoredAccentColour> = {
  amber: 'AMBER',
  red: 'RED',
  violet: 'VIOLET',
  blue: 'BLUE',
};

/** What the caret's line in the margin runs beside (issue #370). */
const MARKER_SPAN_FROM_ROW: Record<StoredActiveBlockMarkerSpan, ActiveBlockMarkerSpan> = {
  BLOCK: 'block',
  LINE: 'line',
};
const MARKER_SPAN_TO_ROW: Record<ActiveBlockMarkerSpan, StoredActiveBlockMarkerSpan> = {
  block: 'BLOCK',
  line: 'LINE',
};

const CODE_LINE_NUMBERS_FROM_ROW: Record<StoredCodeLineNumbers, CodeLineNumbers> = {
  OFF: 'off',
  HOVER: 'hover',
  ALWAYS: 'always',
};
const CODE_LINE_NUMBERS_TO_ROW: Record<CodeLineNumbers, StoredCodeLineNumbers> = {
  off: 'OFF',
  hover: 'HOVER',
  always: 'ALWAYS',
};

/** The clock a time of day is written on (issue #255). */
const TIME_FORMAT_FROM_ROW: Record<StoredTimeFormat, TimeFormat> = {
  AUTO: 'auto',
  H24: '24h',
  H12: '12h',
};
const TIME_FORMAT_TO_ROW: Record<TimeFormat, StoredTimeFormat> = {
  auto: 'AUTO',
  '24h': 'H24',
  '12h': 'H12',
};

/**
 * The fields of a change stored under an enum of their own, in the row's
 * spelling; a field left out stays out.
 */
function storedChoices(body: UpdateUserPreferencesRequest) {
  return {
    ...(body.chatScroll === undefined ? {} : { chatScroll: CHAT_SCROLL_TO_ROW[body.chatScroll] }),
    ...(body.outlinePinned === undefined
      ? {}
      : { outlinePinned: OUTLINE_PINNED_TO_ROW[body.outlinePinned] }),
    ...(body.outlineTransparency === undefined
      ? {}
      : { outlineTransparency: OUTLINE_TRANSPARENCY_TO_ROW[body.outlineTransparency] }),
    ...(body.activeBlockMarkerSpan === undefined
      ? {}
      : { activeBlockMarkerSpan: MARKER_SPAN_TO_ROW[body.activeBlockMarkerSpan] }),
    ...(body.codeLineNumbers === undefined
      ? {}
      : { codeLineNumbers: CODE_LINE_NUMBERS_TO_ROW[body.codeLineNumbers] }),
    ...(body.timeFormat === undefined ? {} : { timeFormat: TIME_FORMAT_TO_ROW[body.timeFormat] }),
    ...(body.motion === undefined ? {} : { motion: MOTION_TO_ROW[body.motion] }),
    ...(body.accent === undefined ? {} : { accent: ACCENT_TO_ROW[body.accent] }),
  };
}

/**
 * The person's own settings that follow them from device to device: the
 * interface language (issue #98), the clock a time is written on (issue
 * #255), how the AI chat scrolls while an answer arrives (issue #282), how a
 * pinned page outline behaves (issue #283), whether the editor marks the
 * block the caret is in and whether only its line (issues #238, #370), the browser's spell check (issue #294),
 * whether typed short codes become symbols (issue #380),
 * whether the others on a page see one's device type (issue #297),
 * whether an open tab announces a finished chat answer (issue #320),
 * the line numbers of code blocks (issue #321), how much the interface
 * moves and whether its chrome steps back while one writes (issue #299),
 * the accent colour the interface draws in (issue #371),
 * whether the start page shows what is due soon (issue #353),
 * which workspace the logo opens (issue #369)
 * and which models the chat's model menu
 * offers (issue #271). The row they live on is the account itself, because a
 * preference that belongs to the person has no better owner.
 */
@Injectable()
export class PreferencesService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async get(userId: string): Promise<UserPreferences> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        locale: true,
        chatScroll: true,
        outlinePinned: true,
        outlineTransparency: true,
        outlineDodge: true,
        outlineHoverExpand: true,
        activeBlockMarker: true,
        activeBlockMarkerSpan: true,
        presenceDeviceType: true,
        chatDoneNotification: true,
        codeLineNumbers: true,
        motion: true,
        accent: true,
        typingFocus: true,
        overviewUpcoming: true,
        overviewLayout: true,
        homeWorkspaceId: true,
        timeFormat: true,
        timeZone: true,
        spellcheck: true,
        spellcheckLanguage: true,
        symbolShortcuts: true,
        chatModels: true,
      },
    });
    if (user === null)
      throw AppError.unauthenticated('Session references a user that no longer exists');
    return {
      locale: isLocale(user.locale) ? user.locale : null,
      chatScroll: CHAT_SCROLL_FROM_ROW[user.chatScroll],
      outlinePinned: OUTLINE_PINNED_FROM_ROW[user.outlinePinned],
      outlineTransparency: OUTLINE_TRANSPARENCY_FROM_ROW[user.outlineTransparency],
      outlineDodge: user.outlineDodge,
      outlineHoverExpand: user.outlineHoverExpand,
      activeBlockMarker: user.activeBlockMarker,
      activeBlockMarkerSpan: MARKER_SPAN_FROM_ROW[user.activeBlockMarkerSpan],
      presenceDeviceType: user.presenceDeviceType,
      chatDoneNotification: user.chatDoneNotification,
      codeLineNumbers: CODE_LINE_NUMBERS_FROM_ROW[user.codeLineNumbers],
      motion: MOTION_FROM_ROW[user.motion],
      accent: ACCENT_FROM_ROW[user.accent],
      typingFocus: user.typingFocus,
      overviewUpcoming: user.overviewUpcoming,
      overviewLayout: withUpcoming(
        normalizeOverviewLayout(user.overviewLayout),
        user.overviewUpcoming,
      ),
      homeWorkspaceId:
        user.homeWorkspaceId !== null && (await this.reachesWorkspace(userId, user.homeWorkspaceId))
          ? user.homeWorkspaceId
          : null,
      timeFormat: TIME_FORMAT_FROM_ROW[user.timeFormat],
      // A zone a newer runtime dropped reads as the device's, never an error.
      timeZone: user.timeZone !== null && isUsableTimeZone(user.timeZone) ? user.timeZone : null,
      spellcheck: user.spellcheck,
      spellcheckLanguage: isSpellcheckLanguage(user.spellcheckLanguage)
        ? user.spellcheckLanguage
        : null,
      symbolShortcuts: user.symbolShortcuts,
      chatModels: user.chatModels,
    };
  }

  /** Only what the request names changes; a field left out stays as it is. */
  async update(userId: string, body: UpdateUserPreferencesRequest): Promise<UserPreferences> {
    await this.assertChoices(userId, body);
    const layout = await this.layoutChange(userId, body);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...storedChoices(body),
        ...layout,
        ...(body.locale === undefined ? {} : { locale: body.locale }),
        ...(body.outlineDodge === undefined ? {} : { outlineDodge: body.outlineDodge }),
        ...(body.outlineHoverExpand === undefined
          ? {}
          : { outlineHoverExpand: body.outlineHoverExpand }),
        ...(body.activeBlockMarker === undefined
          ? {}
          : { activeBlockMarker: body.activeBlockMarker }),
        ...(body.presenceDeviceType === undefined
          ? {}
          : { presenceDeviceType: body.presenceDeviceType }),
        ...(body.chatDoneNotification === undefined
          ? {}
          : { chatDoneNotification: body.chatDoneNotification }),
        ...(body.typingFocus === undefined ? {} : { typingFocus: body.typingFocus }),
        ...(body.overviewUpcoming === undefined ? {} : { overviewUpcoming: body.overviewUpcoming }),
        ...(body.homeWorkspaceId === undefined ? {} : { homeWorkspaceId: body.homeWorkspaceId }),
        ...(body.timeZone === undefined ? {} : { timeZone: body.timeZone }),
        ...(body.spellcheck === undefined ? {} : { spellcheck: body.spellcheck }),
        ...(body.spellcheckLanguage === undefined
          ? {}
          : { spellcheckLanguage: body.spellcheckLanguage }),
        ...(body.symbolShortcuts === undefined ? {} : { symbolShortcuts: body.symbolShortcuts }),
        ...(body.chatModels === undefined ? {} : { chatModels: body.chatModels }),
      },
    });
    return this.get(userId);
  }

  /**
   * The start page's arrangement (issue #375). `null` is the default again,
   * with "Demnächst fällig" back on; a change is applied to what is stored.
   * The `hidden` of `upcoming` is written to `overviewUpcoming` rather than
   * into the layout, so the switch in the appearance settings and the one on
   * the start page are the same switch. An explicit `overviewUpcoming` in the
   * same request wins, because it comes after this in the update.
   */
  private async layoutChange(
    userId: string,
    body: UpdateUserPreferencesRequest,
  ): Promise<Prisma.UserUpdateInput> {
    if (body.overviewLayout === undefined) return {};
    if (body.overviewLayout === null) {
      return { overviewLayout: Prisma.DbNull, overviewUpcoming: true };
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { overviewLayout: true, overviewUpcoming: true },
    });
    if (user === null)
      throw AppError.unauthenticated('Session references a user that no longer exists');
    const next = applyOverviewLayoutPatch(
      withUpcoming(normalizeOverviewLayout(user.overviewLayout), user.overviewUpcoming),
      body.overviewLayout,
    );
    const upcomingHidden = next.blocks.find((entry) => entry.block === 'upcoming')?.hidden ?? false;
    return {
      overviewLayout: {
        width: next.width,
        blocks: next.blocks.map((entry) =>
          entry.block === 'upcoming' ? { ...entry, hidden: false } : entry,
        ),
      },
      overviewUpcoming: !upcomingHidden,
    };
  }

  /**
   * The choices that name something outside the row, checked before anything
   * is written: the chat's models (issue #271) and the logo's workspace
   * (issue #369). A workspace the account cannot open gets the answer one
   * that does not exist gets, so an id is not confirmed to a non-member.
   */
  private async assertChoices(userId: string, body: UpdateUserPreferencesRequest): Promise<void> {
    if (body.chatModels !== undefined) await this.assertOfferedModels(body.chatModels);
    const home = body.homeWorkspaceId;
    if (typeof home === 'string' && !(await this.reachesWorkspace(userId, home))) {
      throw AppError.notFound('Workspace');
    }
  }

  /**
   * Whether the account can open this workspace: a membership of a workspace
   * that is not archived, as the workspace list counts it (issue #369). A
   * credential confined to one workspace reaches only that one. Asked on
   * write and again on every read, because leaving or archiving a workspace
   * does not touch this row, and the logo must then fall back to the
   * workspace last used instead of leading nowhere.
   */
  private async reachesWorkspace(userId: string, workspaceId: string): Promise<boolean> {
    const membership = await this.prisma.workspaceMember.findFirst({
      where: {
        userId,
        workspace: { archivedAt: null },
        ...confinedMembershipWhere(),
        // After the confinement, so a confined credential naming another
        // workspace finds nothing rather than its own.
        AND: [{ workspaceId }],
      },
      select: { id: true },
    });
    return membership !== null;
  }

  /**
   * A new list may only name models the chat can offer right now, the enabled
   * rows of the registry (issue #271). Refused rather than dropped, naming
   * the slugs, because a typo an agent made would otherwise vanish without a
   * word. What an admin removes later stays in the stored list and is ignored
   * when the menu is drawn.
   */
  private async assertOfferedModels(slugs: readonly string[]): Promise<void> {
    if (slugs.length === 0) return;
    const rows = await this.prisma.aiModel.findMany({
      where: { slug: { in: [...slugs] }, enabled: true },
      select: { slug: true },
    });
    const offered = new Set(rows.map((row) => row.slug));
    const unknown = slugs.filter((slug) => !offered.has(slug));
    if (unknown.length > 0) {
      throw AppError.validation(
        `Not an enabled model of the registry: ${unknown.join(', ')}. GET /api/ai/models lists the slugs.`,
        { unknownModels: unknown },
      );
    }
  }
}

/** The layout as read: `upcoming` is hidden exactly when the account switched it off. */
function withUpcoming(layout: OverviewLayout, overviewUpcoming: boolean): OverviewLayout {
  return {
    width: layout.width,
    blocks: layout.blocks.map((entry) =>
      entry.block === 'upcoming' ? { ...entry, hidden: !overviewUpcoming } : entry,
    ),
  };
}
