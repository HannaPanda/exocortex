import { z } from 'zod';

import { overviewLayoutPatchSchema, overviewLayoutSchema } from './overview-layout';
import { isUsableTimeZone } from './zoned-time';

/**
 * The interface languages this deployment speaks (issue #98, ADR-062).
 *
 * German comes first and is the source: every other catalogue in
 * `@exocortex/i18n` is translated from it, and a key missing anywhere falls
 * back to it. Adding a language is one entry here plus its message files --
 * `pnpm i18n:translate --locale <id>` writes those -- and nothing else in the
 * application changes.
 *
 * The ids are BCP 47 tags as `Intl` accepts them, so the same string drives the
 * message catalogue, `Intl.DateTimeFormat` and `<html lang>`.
 */
export const SUPPORTED_LOCALES = ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt-BR'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'de';

export const localeSchema = z.enum(SUPPORTED_LOCALES);

/**
 * Each language in its own words, because a person looking for their language
 * in a list of foreign ones reads its name in their own script, not in ours.
 * Deliberately not a message: this list must be readable whatever the
 * interface currently speaks.
 */
export const LOCALE_ENDONYMS: Record<Locale, string> = {
  de: 'Deutsch',
  en: 'English',
  es: 'Español',
  fr: 'Français',
  it: 'Italiano',
  nl: 'Nederlands',
  pl: 'Polski',
  'pt-BR': 'Português (Brasil)',
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * How the AI chat's transcript moves while an answer arrives (issue #282).
 *
 * `follow` keeps the newest line in view until the reader scrolls up (issue
 * #242), and is the default. `answerStart` brings the question to the top of
 * the transcript once, when the answer starts, and then leaves the view
 * alone: the answer grows downwards out of sight and is read from its first
 * line.
 */
export const CHAT_SCROLL_MODES = ['follow', 'answerStart'] as const;
export const chatScrollModeSchema = z.enum(CHAT_SCROLL_MODES);
export type ChatScrollMode = z.infer<typeof chatScrollModeSchema>;
export const DEFAULT_CHAT_SCROLL_MODE: ChatScrollMode = 'follow';

/**
 * Where a pinned page outline sits (issue #283).
 *
 * `column` gives the list a column of the page area and the text moves aside
 * (issue #267), and is the default. `overlay` leaves the text where it is and
 * lays the list over it, covering what lies underneath where the margin is
 * too narrow to hold it.
 */
export const OUTLINE_PINNED_MODES = ['column', 'overlay'] as const;
export const outlinePinnedModeSchema = z.enum(OUTLINE_PINNED_MODES);
export type OutlinePinnedMode = z.infer<typeof outlinePinnedModeSchema>;
export const DEFAULT_OUTLINE_PINNED_MODE: OutlinePinnedMode = 'column';

/**
 * How much of the text an overlaid outline lets through (issue #283): `none`
 * is opaque, `light` and `strong` let the covered text show through, and the
 * list comes back to full strength under the pointer or the keyboard focus.
 * Only read while `outlinePinned` is `overlay`.
 */
export const OUTLINE_TRANSPARENCIES = ['none', 'light', 'strong'] as const;
export const outlineTransparencySchema = z.enum(OUTLINE_TRANSPARENCIES);
export type OutlineTransparency = z.infer<typeof outlineTransparencySchema>;
export const DEFAULT_OUTLINE_TRANSPARENCY: OutlineTransparency = 'none';

/**
 * Whether an overlaid outline steps aside for the line being written on
 * (issue #283): with the caret on a line the list covers, the list moves up
 * or down out of the way. On by default, because it only acts on a list the
 * reader already chose to lay over the text, and a hidden caret is the one
 * thing that choice should not cost. Only read while `outlinePinned` is
 * `overlay`.
 */
export const DEFAULT_OUTLINE_DODGE = true;

/**
 * Whether the outline's scale opens its list as soon as the pointer rests on
 * it, the way Notion's does, rather than on a click (issue #283). A middle
 * way between the scale and a pinned list. Off by default, which is the
 * behaviour since #194; touch and the keyboard open it as before either way.
 */
export const DEFAULT_OUTLINE_HOVER_EXPAND = false;

/**
 * Whether the editor marks the block the caret is in with a short line in the
 * left margin while it has the focus (issue #238). On by default: on a long or
 * nested page the caret alone is hard to find, and the mark is a hairline in
 * the gutter that moves nothing. Off for a reader who finds any movement
 * beside the text a distraction.
 */
export const DEFAULT_ACTIVE_BLOCK_MARKER = true;

/**
 * Whether the others on a page see which kind of device this person is on,
 * "Desktop" or "Mobil", beside their avatar (issue #297).
 *
 * On by default. The type is coarse (two values, worked out in the browser
 * from the pointer and the screen width, never from the user agent), it
 * travels only over the page's awareness to the people who have the page
 * open at that moment, and nothing stores it. What it answers is the
 * question a second avatar of one's own raises: which of these is me on the
 * phone. Off sends no device type at all; the own other connection is still
 * recognisable as one's own, just without the type.
 */
export const DEFAULT_PRESENCE_DEVICE_TYPE = true;

/**
 * Whether an open tab announces a finished AI chat answer with the browser's
 * own notification while the tab is out of sight (issue #320).
 *
 * On by default, because the wish alone shows nothing: the browser's
 * permission is the second half, asked for only on a deliberate click in the
 * settings or the palette, never when a page loads. A person who already
 * allowed notifications for push has said yes to being nudged by this site.
 */
export const DEFAULT_CHAT_DONE_NOTIFICATION = true;

/**
 * Pale line numbers in the left margin of a page's code blocks (issue #321).
 *
 * `off` shows none, `hover` shows them while the pointer rests on the block,
 * `always` shows them all the time. Only the rendering: a number is drawn by
 * the editor beside the code and is never part of the text, so it is not
 * copied, not exported and not stored.
 *
 * `hover` by default. Most code on a page is read as a whole, and a column of
 * numbers beside every snippet is noise; the moment one points at a block to
 * talk about line twelve, they are there. The margin they stand in is kept in
 * every mode but `off`, so their coming and going never moves the code.
 *
 * A setting of the person rather than of the block: whether one reads with
 * numbers is a habit, the same on every page, and a per-block switch would be
 * a decision every writer has to make for every reader.
 */
export const CODE_LINE_NUMBER_MODES = ['off', 'hover', 'always'] as const;
export const codeLineNumbersSchema = z.enum(CODE_LINE_NUMBER_MODES);
export type CodeLineNumbers = z.infer<typeof codeLineNumbersSchema>;
export const DEFAULT_CODE_LINE_NUMBERS: CodeLineNumbers = 'hover';

/**
 * What the caret's line in the margin runs beside (issue #370). `block`
 * marks the whole text block the caret is in, top to bottom (issue #238);
 * `line` only the row the caret stands on, so in a long paragraph the eye
 * lands on the very line being written. A code block marks the caret's line
 * in both modes (issue #338): a block of code is read line by line anyway.
 *
 * `block` by default: it is what the line has always done, and it is the
 * calmer of the two, because it moves only when the caret leaves a block.
 */
export const ACTIVE_BLOCK_MARKER_SPANS = ['block', 'line'] as const;
export const activeBlockMarkerSpanSchema = z.enum(ACTIVE_BLOCK_MARKER_SPANS);
export type ActiveBlockMarkerSpan = z.infer<typeof activeBlockMarkerSpanSchema>;
export const DEFAULT_ACTIVE_BLOCK_MARKER_SPAN: ActiveBlockMarkerSpan = 'block';

/**
 * How much the interface moves for this person (issue #299).
 *
 * `off` stills every transition and animation, as `prefers-reduced-motion`
 * does: a menu appears, a loading state appears after its wait, nothing
 * glides. `subtle` is the vocabulary DESIGN.md describes ("Motion"): one
 * curve, `duration-fast` for every transition. `more` lets the same
 * transitions run longer and adds the ones that are only worth having when
 * somebody asked for them (a menu growing out of its trigger, the AI's text
 * fading in as it arrives). Every one of them still reports a state change
 * (the Motion-Is-State Rule); `more` is never decoration.
 *
 * The operating system's `prefers-reduced-motion` wins over every choice
 * here: it is a need, this is a taste.
 */
export const MOTION_LEVELS = ['off', 'subtle', 'more'] as const;
export const motionLevelSchema = z.enum(MOTION_LEVELS);
export type MotionLevel = z.infer<typeof motionLevelSchema>;
export const DEFAULT_MOTION_LEVEL: MotionLevel = 'subtle';

/**
 * The signal colour the interface draws in for this person (issue #371).
 *
 * `amber` is the brand and the default. The others replace the whole signal
 * scale (`--primary`, `--primary-text`, `--ring`, `--accent-solid`,
 * `--accent-strong`, `--signal-line`) through `<html data-accent>`, each
 * measured to the same WCAG AA thresholds as the amber (DESIGN.md, "Accent
 * colours"). The logo keeps its amber whatever is chosen: a brand mark is not
 * a preference.
 */
export const ACCENT_COLOURS = ['amber', 'red', 'violet', 'blue'] as const;
export const accentColourSchema = z.enum(ACCENT_COLOURS);
export type AccentColour = z.infer<typeof accentColourSchema>;
export const DEFAULT_ACCENT_COLOUR: AccentColour = 'amber';

/**
 * The focus mode (issue #299): while somebody writes into a page, the chrome
 * around it (the navigation, the top bar, the context panel) fades away, and
 * the first movement of the pointer brings it back. Nothing moves or changes
 * size, so the line being written stays exactly where it was. Off by
 * default, because chrome that disappears is a surprise to anybody who did
 * not ask for it.
 */
export const DEFAULT_TYPING_FOCUS = false;

/**
 * Whether a workspace's start page shows "Demnächst fällig" (issue #353). On
 * by default: the section only appears while a calendar view has something
 * ahead, so it costs nobody without one a line.
 */
export const DEFAULT_OVERVIEW_UPCOMING = true;

/**
 * How long an AI chat run has to have taken before its end is announced
 * (issue #320), in milliseconds, counted from when the message was sent.
 *
 * Twenty seconds: a short answer is usually over before somebody has settled
 * into another tab, and a notification for it would arrive while they are
 * still glancing back. A run that searches, reads pages or writes is
 * typically well beyond it, and those are the waits worth leaving.
 */
export const AI_RUN_NOTIFY_AFTER_MS = 20_000;

/**
 * Which models the AI chat's model menu offers this person (issue #271), as
 * registry slugs.
 *
 * Per person rather than per workspace: which models somebody wants to see is
 * a habit and a budget of their own (two people in one workspace may well use
 * different ones), while which models exist at all is already decided
 * centrally in the model registry by an admin (ADR-032/063/083). An empty list
 * is no choice: the menu shows every enabled model, as it always did. The
 * menu always keeps the model a conversation is using and the deployment's
 * default, and has a way to show all; a slug the registry no longer has is
 * ignored when read, so removing a model never breaks anybody's list.
 */
export const MAX_CHAT_MODELS = 200;
export const chatModelsSchema = z
  .array(z.string().trim().min(1).max(200))
  .max(MAX_CHAT_MODELS)
  .transform((slugs) => [...new Set(slugs)]);

/**
 * How a time of day is written for this person (issue #255).
 *
 * `auto` follows the interface language, the way `Intl` writes it: German
 * 14:30, English 2:30 PM. `24h` and `12h` hold the clock whatever the
 * language, for a person who reads English with a European clock or the
 * reverse. Only the rendering: an instant is stored and exchanged as UTC, and
 * a date without a time has no clock at all.
 */
export const TIME_FORMATS = ['auto', '24h', '12h'] as const;
export const timeFormatSchema = z.enum(TIME_FORMATS);
export type TimeFormat = z.infer<typeof timeFormatSchema>;
export const DEFAULT_TIME_FORMAT: TimeFormat = 'auto';

/**
 * The zone this person reads times in (issue #328), an IANA id such as
 * `Europe/Berlin`. `null` follows the device: the browser's own zone, which
 * is what everybody read before the choice existed. Kept as written, the
 * way `validTimeZone` keeps it, and refused when the runtime does not know
 * it, because a zone that cannot be formatted in would only fail later, on
 * every screen. Only the rendering: an instant is stored and exchanged as UTC.
 */
export const timeZoneIdSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isUsableTimeZone, { message: 'Unknown time zone' });

/**
 * The browser's spell check in the editor, the page title and the AI chat's
 * input (issue #294).
 *
 * eXocortex checks nothing itself and sends no text anywhere: it only tells
 * the browser whether to check (`spellcheck`) and in which language the text
 * is written (`lang`). Which words are marked, and what the context menu
 * suggests, is the browser's own dictionary. Firefox picks its dictionary
 * from `lang`; Chrome and Edge check against the languages enabled in their
 * own settings and largely ignore it; Safari follows the operating system.
 *
 * On by default, which is what the browser did before anyone asked. The
 * language list is BCP 47 tags with a region where the spelling differs by
 * region (de-CH writes no ß, en-GB colour). `null` follows the interface
 * language, so somebody who never chose writes in the language they read.
 */
export const DEFAULT_SPELLCHECK = true;
export const SPELLCHECK_LANGUAGES = [
  'de-DE',
  'de-AT',
  'de-CH',
  'en-US',
  'en-GB',
  'es',
  'fr',
  'it',
  'nl',
  'pl',
  'pt-BR',
  'pt-PT',
] as const;
export const spellcheckLanguageSchema = z.enum(SPELLCHECK_LANGUAGES);
export type SpellcheckLanguage = z.infer<typeof spellcheckLanguageSchema>;

export function isSpellcheckLanguage(value: unknown): value is SpellcheckLanguage {
  return typeof value === 'string' && (SPELLCHECK_LANGUAGES as readonly string[]).includes(value);
}

/**
 * Short codes in brackets the editor turns into a symbol as they are typed
 * (issue #380), the way Jira does: `(/)` becomes ✅ the moment the closing
 * bracket is typed. The first eight are Jira's, `(!)`, `(*)`, `(on)` and
 * `(flag)` are Jira's too and were added because they read the same way.
 * Only lower case, so `(X)` or `(N)` in a text stay what they are.
 *
 * On by default: the codes are rare in prose, Strg + Z right after a
 * replacement brings the brackets back, and a shortcut nobody has switched on
 * is one nobody finds. The switch is the person's, for somebody who numbers
 * with `(i)` or writes `(x)` as a variable.
 */
export const SYMBOL_SHORTCUTS = [
  { code: '(/)', symbol: '✅' },
  { code: '(x)', symbol: '❌' },
  { code: '(i)', symbol: 'ℹ️' },
  { code: '(?)', symbol: '❓' },
  { code: '(+)', symbol: '➕' },
  { code: '(-)', symbol: '➖' },
  { code: '(y)', symbol: '👍' },
  { code: '(n)', symbol: '👎' },
  { code: '(!)', symbol: '⚠️' },
  { code: '(*)', symbol: '⭐' },
  { code: '(on)', symbol: '💡' },
  { code: '(flag)', symbol: '🚩' },
] as const;
export type SymbolShortcut = (typeof SYMBOL_SHORTCUTS)[number];
export const DEFAULT_SYMBOL_SHORTCUTS = true;

/**
 * The account's own settings that belong to the person rather than to a
 * workspace or a device: the interface language, how a time of day is
 * written and in which zone, how the AI chat scrolls and which models its menu offers, how
 * a pinned page outline behaves, the browser's spell check, whether typed short codes
 * become symbols, whether the
 * others on a page see the kind of device one is on, the line numbers of
 * code blocks, how much the interface moves and in which accent colour,
 * whether its chrome steps back
 * while one writes, whether the start page shows what is due soon, and which
 * workspace the logo opens.
 *
 * `locale: null` means the account never chose. It is a different answer from
 * `'de'`: an undecided account follows its browser, a decided one does not.
 */
export const userPreferencesSchema = z.object({
  locale: localeSchema.nullable(),
  chatScroll: chatScrollModeSchema,
  outlinePinned: outlinePinnedModeSchema,
  outlineTransparency: outlineTransparencySchema,
  outlineDodge: z.boolean(),
  outlineHoverExpand: z.boolean(),
  activeBlockMarker: z.boolean(),
  activeBlockMarkerSpan: activeBlockMarkerSpanSchema,
  presenceDeviceType: z.boolean(),
  chatDoneNotification: z.boolean(),
  codeLineNumbers: codeLineNumbersSchema,
  motion: motionLevelSchema,
  accent: accentColourSchema,
  typingFocus: z.boolean(),
  /** Whether the start page shows the calendar views' next dated rows (issue #353). */
  overviewUpcoming: z.boolean(),
  /**
   * How the start page of a workspace is arranged, the same for every
   * workspace this person opens (issue #375). Always whole: a person who
   * never changed it reads the default.
   */
  overviewLayout: overviewLayoutSchema,
  /**
   * The workspace the logo and `/arbeitsbereich` open (issue #369). `null`
   * opens the one this browser was in last (issue #307), and so does a
   * chosen workspace the account can no longer reach: the API answers it as
   * `null` rather than as an id that leads nowhere.
   */
  homeWorkspaceId: z.string().nullable(),
  timeFormat: timeFormatSchema,
  /** `null` follows the device's own zone. */
  timeZone: z.string().nullable(),
  spellcheck: z.boolean(),
  /** `null` follows the interface language. */
  spellcheckLanguage: spellcheckLanguageSchema.nullable(),
  /** Whether `(/)`, `(x)` and the others become symbols while typing (issue #380). */
  symbolShortcuts: z.boolean(),
  /** Slugs, as stored: may name a model the registry no longer offers. */
  chatModels: z.array(z.string()),
});
export type UserPreferences = z.infer<typeof userPreferencesSchema>;

/**
 * A change to some of them: a field left out stays as it is, so a client
 * that only knows the language cannot reset the scrolling or the outline,
 * and the reverse.
 * `locale: null` is not "leave it", it clears the choice.
 */
export const updateUserPreferencesRequestSchema = z
  .object({
    locale: localeSchema.nullable().optional(),
    chatScroll: chatScrollModeSchema.optional(),
    outlinePinned: outlinePinnedModeSchema.optional(),
    outlineTransparency: outlineTransparencySchema.optional(),
    outlineDodge: z.boolean().optional(),
    outlineHoverExpand: z.boolean().optional(),
    activeBlockMarker: z.boolean().optional(),
    activeBlockMarkerSpan: activeBlockMarkerSpanSchema.optional(),
    presenceDeviceType: z.boolean().optional(),
    chatDoneNotification: z.boolean().optional(),
    codeLineNumbers: codeLineNumbersSchema.optional(),
    motion: motionLevelSchema.optional(),
    accent: accentColourSchema.optional(),
    typingFocus: z.boolean().optional(),
    overviewUpcoming: z.boolean().optional(),
    /**
     * A change to the start page's arrangement (see `overviewLayoutPatchSchema`);
     * `null` goes back to the default, "Demnächst fällig" included.
     */
    overviewLayout: overviewLayoutPatchSchema.nullable().optional(),
    /** A workspace the account is a member of; `null` goes back to "last used". */
    homeWorkspaceId: z.string().min(1).max(64).nullable().optional(),
    timeFormat: timeFormatSchema.optional(),
    /** `null` clears the choice and follows the device's zone again. */
    timeZone: timeZoneIdSchema.nullable().optional(),
    spellcheck: z.boolean().optional(),
    /** `null` clears the choice and follows the interface language again. */
    spellcheckLanguage: spellcheckLanguageSchema.nullable().optional(),
    symbolShortcuts: z.boolean().optional(),
    /** Replaces the whole list; `[]` clears the choice and shows every model again. */
    chatModels: chatModelsSchema.optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'At least one field must be provided',
  });
export type UpdateUserPreferencesRequest = z.infer<typeof updateUserPreferencesRequestSchema>;
